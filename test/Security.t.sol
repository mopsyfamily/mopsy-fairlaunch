// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {ForkBase} from "./Base.t.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Actions} from "@uniswap/v4-periphery/src/libraries/Actions.sol";
import {IERC721Permit_v4} from "@uniswap/v4-periphery/src/interfaces/IERC721Permit_v4.sol";
import {INotifier} from "@uniswap/v4-periphery/src/interfaces/INotifier.sol";
import {FairLaunchFactory} from "../src/FairLaunchFactory.sol";
import {FairLaunchHook} from "../src/FairLaunchHook.sol";
import {LaunchToken} from "../src/LaunchToken.sol";
import {ProtocolLPLocker} from "../src/ProtocolLPLocker.sol";
import {VestingVault} from "../src/VestingVault.sol";
import {Elysium} from "../src/Elysium.sol";

interface IProtocolFeesLive {
    function owner() external view returns (address);
    function setProtocolFeeController(address controller) external;
    function setProtocolFee(PoolKey memory key, uint24 newProtocolFee) external;
}

/// Reward manipulation and permanent-lock bypass attempts against the real Elysium v4 deployment.
contract SecurityForkTest is ForkBase {
    address constant WHYPE = Elysium.WHYPE;
    address attacker = makeAddr("attacker");

    // ───────────────────────── holder rewards ─────────────────────────

    /// Buy big right before a payout, trigger it, dump: earns nothing from fees paid by others before joining.
    function test_rewards_sandwichAroundDistributeEarnsNothing() public {
        (uint256 id, LaunchToken t) = _launch(_params(WHYPE));
        PoolId pid = factory.getLaunch(id).poolId;
        _fundWhype(alice, 2 ether);
        _fundWhype(bob, 10 ether);
        _swap(alice, id, true, -2 ether); // long-term holder
        _swap(bob, id, true, -10 ether); // fee streamed to alice (and bob, who keeps what he bought)
        vm.warp(vm.getBlockTimestamp() + t.REWARD_DURATION());
        uint256 aliceBefore = t.claimable(alice);
        assertGt(aliceBefore, 0);
        assertGt(hook.pendingHolderFees(pid), 0, "a payout is waiting");

        _fundWhype(attacker, 100 ether);
        _swap(attacker, id, true, -100 ether);
        assertEq(t.claimable(attacker), 0, "own buy credits others only");
        vm.prank(attacker);
        hook.distribute(pid);
        assertEq(t.claimable(attacker), 0, "distribute allocates nothing new");
        uint256 f0 = hook.pendingFees(pid);
        _swap(attacker, id, false, -int256(t.balanceOf(attacker)));
        uint256 sellFee = hook.pendingFees(pid) - f0;
        vm.prank(attacker);
        uint256 got = t.claimRewards();

        assertGt(sellFee, 0);
        assertEq(got, 0, "held for zero time: nothing from the stream, not even from their own fees");
        assertLt(IERC20(WHYPE).balanceOf(attacker), 100 ether, "round trip loses money");
        assertGe(t.claimable(alice), aliceBefore, "existing holders not diluted retroactively");
    }

    /// Rewards credited while no one is eligible go to the fee recipient, so there is no pot to grab later.
    function test_rewards_noPotWhenNobodyEligible() public {
        (uint256 id, LaunchToken t) = _launch(_params(WHYPE));
        PoolId pid = factory.getLaunch(id).poolId;
        _fundWhype(alice, 1 ether);
        _swap(alice, id, true, -1 ether);
        _swap(alice, id, false, -int256(t.balanceOf(alice))); // back to zero eligible supply
        assertEq(t.eligibleSupply(), 0);
        uint256 holderBefore = hook.pendingHolderFees(pid);
        _fundWhype(bob, 1 ether);
        _swap(bob, id, true, -1 ether); // nobody eligible when this fee is taken
        assertEq(hook.pendingHolderFees(pid), holderBefore, "refused share not reserved for holders");
        (uint256 toRecipient, uint256 toHolders,) = hook.distribute(pid);
        assertEq(toHolders, holderBefore);
        assertGt(toRecipient, 0.02 ether * 99 / 100);
        assertEq(t.claimable(bob), 0);
    }

    /// Locked or vesting tokens and every infrastructure address are excluded, permanently.
    function test_rewards_exclusionsFixed() public {
        FairLaunchFactory.LaunchParams memory p = _params(WHYPE);
        p.lockBps = 10_000; // the creator's whole launch buy is locked
        p.lockDuration = 1 days;
        (uint256 id, LaunchToken t,) = _launchBuy(p, 1 ether);
        address[7] memory ex = [
            address(pm),
            address(posm),
            address(factory),
            address(factory.vault()),
            address(factory.locker()),
            address(hook),
            factory.DEAD()
        ];
        for (uint256 i; i < ex.length; ++i) assertTrue(t.isExcluded(ex[i]));
        assertEq(t.eligibleSupply(), 0, "vault + pool hold everything");
        uint256 sid = factory.getLaunch(id).lockScheduleId;
        _fundWhype(alice, 1 ether);
        _swap(alice, id, true, -1 ether);
        _fundWhype(bob, 1 ether);
        _swap(bob, id, true, -1 ether);
        assertEq(t.claimable(address(factory.vault())), 0);
        assertEq(t.claimable(address(pm)), 0);
        // Released lock becomes eligible from release onward only.
        vm.warp(vm.getBlockTimestamp() + 1 days);
        factory.vault().release(sid);
        assertEq(t.claimable(creator), 0);
        _fundWhype(eve, 1 ether);
        _swap(eve, id, true, -1 ether);
        vm.warp(vm.getBlockTimestamp() + t.REWARD_DURATION());
        assertGt(t.claimable(creator), 0);
    }

    /// Random buys/sells/transfers/claims/distributes by 3 traders on the real pool: holders are never owed more
    /// than the hook allocated to them, and lose at most rounding dust.
    /// forge-config: default.fuzz.runs = 48
    function testFuzz_rewards_conservedUnderRandomTrading(uint256[10] memory ops) public {
        (uint256 id, LaunchToken t) = _launch(_params(WHYPE));
        PoolId pid = factory.getLaunch(id).poolId;
        address[3] memory who = [alice, bob, eve];
        for (uint256 i; i < 3; ++i) _fundWhype(who[i], 20 ether);
        uint256 holderTotal; // everything ever allocated to holders
        for (uint256 i; i < ops.length; ++i) {
            vm.warp(vm.getBlockTimestamp() + bound(ops[i] >> 200, 0, 2 * t.REWARD_DURATION()));
            address a = who[ops[i] % 3];
            uint256 kind = (ops[i] >> 8) % 5;
            uint256 h0 = hook.pendingHolderFees(pid);
            if (kind == 0) {
                _swap(a, id, true, -int256(bound(ops[i] >> 16, 1e15, 2 ether)));
            } else if (kind == 1 && t.balanceOf(a) > 1e18) {
                _swap(a, id, false, -int256(bound(ops[i] >> 16, 1e18, t.balanceOf(a))));
            } else if (kind == 2) {
                uint256 amt = bound(ops[i] >> 16, 0, t.balanceOf(a));
                vm.prank(a);
                t.transfer(who[(ops[i] >> 4) % 3], amt);
            } else if (kind == 3) {
                hook.distribute(pid);
                h0 = 0;
            } else {
                vm.prank(a);
                t.claimRewards();
                h0 = hook.pendingHolderFees(pid) == 0 ? 0 : h0; // claim may have pulled via distribute
            }
            uint256 h1 = hook.pendingHolderFees(pid);
            if (h1 > h0) holderTotal += h1 - h0;
        }
        // A paused stream (nobody eligible) resumes once someone holds: buy if needed, then let the streams run out.
        if (t.eligibleSupply() < t.totalSupply() / 1e6) {
            uint256 h0 = hook.pendingHolderFees(pid);
            _swap(alice, id, true, -1 ether);
            uint256 h1 = hook.pendingHolderFees(pid);
            if (h1 > h0) holderTotal += h1 - h0;
        }
        vm.warp(vm.getBlockTimestamp() + t.REWARD_DURATION());
        uint256 owed;
        for (uint256 i; i < 3; ++i) owed += t.claimable(who[i]) + t.claimedRewards(who[i]);
        assertLe(owed, holderTotal, "never more than allocated");
        assertApproxEqAbs(owed, holderTotal, 20, "at most rounding dust lost");
        assertEq(t.totalRewardsReceived(), holderTotal);
        // Everything owed is payable.
        for (uint256 i; i < 3; ++i) {
            vm.prank(who[i]);
            t.claimRewards();
        }
    }

    // ───────────────────────── permanent LP ─────────────────────────

    function _launched() internal returns (uint256 id, FairLaunchFactory.Launch memory l, ProtocolLPLocker locker) {
        (id,) = _launch(_params(WHYPE));
        l = factory.getLaunch(id);
        locker = factory.locker();
        _fundWhype(alice, 5 ether);
        _swap(alice, id, true, -5 ether);
    }

    function test_lock_permitSignaturesCannotApprove() public {
        (, FairLaunchFactory.Launch memory l, ProtocolLPLocker locker) = _launched();
        (, uint256 eveKey) = makeAddrAndKey("eve");
        bytes32 digest = keccak256("anything");
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(eveKey, digest);
        bytes memory sig = abi.encodePacked(r, s, v);
        // Locker has no isValidSignature (EIP-1271), so no signature can ever speak for it.
        (bool ok,) = address(locker).call(abi.encodeWithSignature("isValidSignature(bytes32,bytes)", digest, sig));
        assertFalse(ok);
        vm.startPrank(eve);
        vm.expectRevert();
        IERC721Permit_v4(address(posm)).permit(eve, l.positionId, block.timestamp + 1, 0, sig);
        vm.expectRevert();
        IERC721Permit_v4(address(posm)).permitForAll(address(locker), eve, true, block.timestamp + 1, 0, sig);
        vm.stopPrank();
        assertEq(IERC721(address(posm)).getApproved(l.positionId), address(0));
        assertFalse(IERC721(address(posm)).isApprovedForAll(address(locker), eve));
    }

    function test_lock_noBurnSubscribeOrApprovalPath() public {
        (uint256 id, FairLaunchFactory.Launch memory l, ProtocolLPLocker locker) = _launched();
        PoolKey memory key = _key(id);
        vm.startPrank(eve);
        // eve's own approvals say nothing about the locker's NFT.
        IERC721(address(posm)).setApprovalForAll(eve, true);
        vm.expectRevert();
        IERC721(address(posm)).approve(eve, l.positionId);
        vm.expectRevert();
        IERC721(address(posm)).safeTransferFrom(address(locker), eve, l.positionId);
        vm.expectRevert();
        INotifier(address(posm)).subscribe(l.positionId, eve, "");
        bytes[] memory p = new bytes[](2);
        p[0] = abi.encode(l.positionId, uint128(0), uint128(0), bytes(""));
        p[1] = abi.encode(key.currency0, key.currency1, eve);
        vm.expectRevert();
        posm.modifyLiquidities(
            abi.encode(abi.encodePacked(uint8(Actions.BURN_POSITION), uint8(Actions.TAKE_PAIR)), p), block.timestamp
        );
        vm.stopPrank();
        assertEq(address(INotifier(address(posm)).subscriber(l.positionId)), address(0));
        assertEq(IERC721(address(posm)).ownerOf(l.positionId), address(locker));
        assertEq(posm.getPositionLiquidity(l.positionId), l.liquidity);
    }

    function test_lock_collectNeverTouchesPrincipal_evenWithProtocolFee() public {
        (uint256 id, FairLaunchFactory.Launch memory l, ProtocolLPLocker locker) = _launched();
        // PoolManager owner powers: protocol fee only (v4 caps it at 0.1% of swap input). Max it out.
        IProtocolFeesLive pf = IProtocolFeesLive(address(pm));
        vm.prank(pf.owner());
        pf.setProtocolFeeController(address(this));
        pf.setProtocolFee(_key(id), (1000 << 12) | 1000);
        for (uint256 i; i < 5; ++i) {
            _fundWhype(bob, 1 ether);
            _swap(bob, id, true, -1 ether);
            _swap(bob, id, false, -int256(LaunchToken(l.token).balanceOf(bob) / 2));
            _collect(l.positionId);
            assertEq(posm.getPositionLiquidity(l.positionId), l.liquidity, "principal unchanged after collect");
        }
        assertGt(IERC20(WHYPE).balanceOf(lpRecipient), 0);
        assertEq(IERC20(WHYPE).balanceOf(address(locker)), 0, "locker never holds proceeds");
        assertEq(IERC20(l.token).balanceOf(address(locker)), 0);
    }

    function test_lock_strayNftsBounceOrStayUnregistered() public {
        (,, ProtocolLPLocker locker) = _launched();
        // Newest pre-existing Elysium v4 position that still exists at the fork block, owned by an EOA.
        uint256 foreign = factory.getLaunch(0).positionId - 1;
        address holder;
        while (true) {
            try IERC721(address(posm)).ownerOf(foreign) returns (address o) {
                if (o.code.length == 0) {
                    holder = o;
                    break;
                }
            } catch {}
            --foreign;
        }
        vm.prank(holder);
        vm.expectRevert(); // no onERC721Received
        IERC721(address(posm)).safeTransferFrom(holder, address(locker), foreign);
        vm.prank(holder);
        IERC721(address(posm)).transferFrom(holder, address(locker), foreign); // plain transfer: stuck, not lockable
        uint256[] memory ids = new uint256[](1);
        ids[0] = foreign;
        vm.prank(lpCollector);
        vm.expectRevert(ProtocolLPLocker.UnknownPosition.selector);
        locker.collectFees(ids);
        vm.prank(eve);
        vm.expectRevert(ProtocolLPLocker.OnlyFactory.selector);
        locker.register(foreign); // only the factory can register; it only does so inside launch()
        vm.prank(address(factory));
        locker.register(foreign);
        vm.prank(address(factory));
        vm.expectRevert(ProtocolLPLocker.AlreadyLocked.selector);
        locker.register(foreign);
    }

    /// No DELEGATECALL, CALLCODE or SELFDESTRUCT anywhere in our deployed runtime code.
    function test_noEscapeOpcodes() public {
        (uint256 id, LaunchToken t) = _launch(_params(WHYPE));
        id;
        address[5] memory cs =
            [address(factory), address(hook), address(t), address(factory.locker()), address(factory.vault())];
        for (uint256 i; i < cs.length; ++i) {
            bytes memory code = cs[i].code;
            // Strip the CBOR metadata tail (its length is in the last two bytes).
            uint256 end = code.length - 2 - (uint256(uint8(code[code.length - 2])) << 8 | uint8(code[code.length - 1]));
            for (uint256 pc; pc < end; ++pc) {
                // The factory embeds LaunchToken's creation code (for `new`), whose own CBOR metadata is data, not
                // instructions: skip it, or its hash bytes can read as 0xff by chance.
                if (_isCborAt(code, pc)) {
                    pc += 52;
                    continue;
                }
                uint8 op = uint8(code[pc]);
                assertTrue(op != 0xf4 && op != 0xf2 && op != 0xff, "escape opcode");
                if (op >= 0x60 && op <= 0x7f) pc += op - 0x5f; // skip PUSH data
            }
        }
    }

    /// `a2 64 "ipfs" 58 22 <34-byte hash> 64 "solc" 43 <3 bytes> 00 33`: one solc metadata block (53 bytes).
    function _isCborAt(bytes memory code, uint256 pc) private pure returns (bool) {
        bytes8 marker = 0xa264697066735822;
        if (pc + 53 > code.length) return false;
        for (uint256 j; j < 8; ++j) {
            if (code[pc + j] != marker[j]) return false;
        }
        return code[pc + 51] == 0x00 && code[pc + 52] == 0x33;
    }
}
